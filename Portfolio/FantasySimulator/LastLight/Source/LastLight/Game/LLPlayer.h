#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "GameFramework/PlayerController.h"
#include "LLPlayer.generated.h"

class UCameraComponent; class UPointLightComponent; class UStaticMeshComponent;

UCLASS()
class LASTLIGHT_API ALLPlayer : public ACharacter
{
	GENERATED_BODY()
public:
	ALLPlayer();
	virtual void BeginPlay() override;
	virtual void Tick(float Dt) override;
	void SetLantern(bool bOn); void SetBowl(bool bOn); void SetPost(bool bOn);
	void Flare() { FlareLeft = 1.3f; }
	void SetCovered(bool bOn);   // 등에 갓을 덮는다: 빛이 발밑에만 떨어진다
	FVector Eye() const;

	float Flame = 1;          // 남은 기름에 따라 1 -> 0
	bool bLantern = false, bBowl = false, bFrozen = false, bCovered = false;

private:
	UPROPERTY() TObjectPtr<UCameraComponent> Camera;
	UPROPERTY() TObjectPtr<USceneComponent> Hand;
	UPROPERTY() TObjectPtr<UPointLightComponent> Light;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Bulb;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Cage;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Cap;
	UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Bars;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Bowl;
	UPROPERTY() TObjectPtr<UStaticMeshComponent> Post;
	float FlareLeft = 0, StepLeft = 80, Time = 0;
	FVector Last = FVector::ZeroVector;
};

/** 키 입력만 읽어 게임에 넘긴다. 봇도 같은 함수를 부른다. */
UCLASS()
class LASTLIGHT_API ALLController : public APlayerController
{
	GENERATED_BODY()
public:
	virtual void PlayerTick(float Dt) override;
	bool bBot = false;
};
