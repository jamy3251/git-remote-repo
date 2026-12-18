#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "LLFigure.generated.h"

class USkeletalMeshComponent; class UAnimSequence; class USoundAttenuation; class UStaticMeshComponent;

/** 사람과, 사람처럼 생긴 것. 겉모습은 둘이 같다. 차이는 걸을 때 자갈 소리뿐이다. */
UCLASS()
class LASTLIGHT_API ALLFigure : public AActor
{
	GENERATED_BODY()
public:
	ALLFigure();
	void Setup(const FString& InWho, bool bInSteps);
	void WalkTo(const FVector& P, float InSpeed);
	void Follow(AActor* Leader);
	void Stop();
	void Collapse();
	void Kneel();                // 주저앉은 채로 남는다
	void Rise();                 // 주저앉았다가 일어난다
	void Dress();                // 빈것이 걸친 여울의 가방, 장화, 방울
	void DropItem(int32 I);
	void Carry();                // 짐꾼의 짐 가방과 방울
	virtual void Tick(float Dt) override;

	FString Who;
	TWeakObjectPtr<AActor> LookAt;
	bool bSteps = true, bMoving = false;
	float Pace = 640, Gap = 170;   // Gap: 따라올 때 앞사람과 두는 거리            // 따라올 때 가장 빠른 걸음. 다친 사람은 느리다
	int32 StepCount = 0;

private:
	enum class EPose : uint8 { None, Idle, Walk, Jog, Fall };
	void Pose(EPose P);
	UStaticMeshComponent* Wear(const TCHAR* Kind, FName Bone, FVector Off, FVector SizeCm, FLinearColor C, FRotator Rot = FRotator::ZeroRotator);
	UPROPERTY() TObjectPtr<USkeletalMeshComponent> Body;
	UPROPERTY() TArray<TObjectPtr<UAnimSequence>> Anims;
	UPROPERTY() TObjectPtr<USoundAttenuation> StepFall;
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Items;
	bool bLie = false;
	TWeakObjectPtr<AActor> Leader;
	FVector Goal = FVector::ZeroVector;
	float Speed = 0, StepLeft = 0, Dead = -1;
	EPose Now = EPose::None;
};
